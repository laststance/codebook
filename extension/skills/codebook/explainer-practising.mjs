/**
 * The Explainer Patterns in which the reader answers first or goes through a mechanism at their own pace: Quiz, Parsons Problem, Scene Player and Scrollytelling.
 *
 * Quiz and Parsons Problem keep the answer behind the reader's: a page without the script has it in a closed `details`, and the script opens it once the reader has answered. Nothing of an answer is kept or sent.
 * Codebook puts answers and lines into an order of its own, knows the right order of lines from the source, and lays out every picture and every text; the page script only changes, orders and hides what is printed.
 * Listed in `explainer-families.mjs`.
 */
import { checkCitation, checkDistinctIds, checkRange, CITED_FIELDS, CODE_LIMITS, codeAround, codeOf, drawnEnd, elementWith, excerptOf, holdsParts, identifier, INFERRED_FIELD, isCounted, isRecord, lineNumber, listForm, listOf, markOf, objectOf, optional, pageScriptOf, placeLink, reasoningOf, shownLinesOf, TEXT_LIMITS, textOf, toButton, wrappable } from './explainer-kit.mjs';

/** Bounds of this family: characters of a text, and lines of code. */
const PRACTISE_LIMITS = { answer: 80, held: 40, heading: 60, told: 400, quizLines: 16, functionLines: 80, pieceLines: 6, fixedLines: 24 };
/** The names of a Quiz's answers. */
const ANSWER_NAMES = 'ABCDE';
/** Draws with the elements and attributes this family needs beside those of every figure. */
const element = elementWith(['details', 'summary'], ['aria-label', 'data-act', 'data-part', 'data-piece', 'data-ground', 'data-right', 'data-set', 'data-verdict', 'data-why']);
/** Draws what stands behind the reader's answer: closed, and opened without a script by the reader. Called by {@link drawQuiz} and {@link drawParsonsProblem}. @example drawnBehind('Show the answer', element('p', {}, 'Two.')) */
const drawnBehind = (summary, ...children) => element('details', { class: 'xp-behind' }, element('summary', {}, summary), children);
/** The fields of a shown piece of one file. */
const CODE_FIELDS = { path: textOf(TEXT_LIMITS.path), line: lineNumber, endLine: lineNumber };
/** Checks the range of a shown piece of code. Called by {@link checkQuiz} and {@link checkParsonsProblem}. @returns The file's lines, or undefined for a file the Wiki does not index. @example checkShownCode({ path: 'a.ts', line: 1, endLine: 40 }, 16, read, report) // notes "code.endLine: must be a line from 1 to 16." */
function checkShownCode(code, most, read, report) {
  const source = read.sourceOf(code.path);
  if (!source) return void report.add('code.path', `“${excerptOf(code.path)}” is no file of the source index (includedSources).`);
  checkRange(code, 'code', { lineCount: source.shown.length, most }, report);
  return source;
}
/** The last line of a cited range. @example lastOf({ line: 3 }) // => 3 */
const lastOf = ({ line, endLine = line }) => endLine;

// ---- Quiz ----

/** A text as answers are compared: without capitals, runs of white space and signs at its end. Called by {@link checkQuiz}. @example comparable(' Two  tries. ') // => 'two tries' */
const comparable = text => text.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[.!?。！？]+$/, '');
/** The fewest characters of a right answer whose repetition gives it away: a number or a short word can stand in a question by chance. */
const TELLING_ANSWER_CHARS = 12;
/** Whether a text that stands before the choice holds the right answer and none of the wrong ones. Called by {@link checkQuiz}. @example givesAway('Why it returns null at once', ['returns null at once', 'throws']) // => true */
function givesAway(text, [right, ...wrong]) {
  const words = comparable(text);
  if (right.length < TELLING_ANSWER_CHARS || !words.includes(right)) return false;
  const others = words.replaceAll(right, '');
  return !wrong.some(answer => others.includes(answer));
}
/** Checks what the fields of a Quiz say together. Called once every field has its form. @example checkQuiz(record, read, report) */
function checkQuiz({ title, question, code, right, wrong }, read, report) {
  if (code) checkShownCode(code, PRACTISE_LIMITS.quizLines, read, report);
  checkCitation(right, 'right', read, report);
  const answers = [right, ...wrong].map(({ text }) => comparable(text));
  wrong.forEach((_answer, index) => {
    const first = answers.indexOf(answers[index + 1]);
    if (first <= index) report.add(`wrong[${index}].text`, first ? `repeats wrong[${first - 1}].text.` : 'is the right answer. Write only answers that are wrong.');
  });
  for (const [place, text] of Object.entries({ title, question })) if (givesAway(text, answers)) report.add(place, 'holds the right answer, which the reader would read before the choice. Say only what is asked.');
}
/** The answers in an order that says nothing about them: numbers by size, words by their letters. Called by {@link drawQuiz}. @example inPlainOrder([{ text: '10 rows' }, { text: '6 rows' }]) // => [{ text: '6 rows' }, { text: '10 rows' }] */
const inPlainOrder = answers => answers.toSorted((one, other) => one.text.localeCompare(other.text, 'en', { numeric: true }));
/**
 * Draws a Quiz: the code it asks about, the question and its answers, and behind them why each is right or wrong.
 * Called for its records.
 * @example drawQuiz(record, read)
 */
function drawQuiz({ point, question, code, right, wrong }, read) {
  const answers = inPlainOrder([right, ...wrong]), nameOf = answer => ANSWER_NAMES[answers.indexOf(answer)];
  const linesOf = ({ path, line, endLine = line }, cited) => shownLinesOf(read.sourceOf(path).shown, line, endLine, cited);
  const isShown = code !== undefined && code.path === right.path && right.line >= code.line && right.line <= code.endLine;
  const drawnCode = code && element('div', {}, element('p', { class: 'xp-at' }, placeLink(read, code)),
    codeOf(linesOf(code, isShown ? [right] : []), number => ({ class: 'xp-line', 'data-note': isShown && number === right.line || undefined })));
  return [
    drawnCode, element('p', { class: 'xp-ask' }, question),
    element('ol', { class: 'xp-answers' }, answers.map((answer, index) => element('li', {}, element('span', { class: 'xp-press', 'data-press': true, 'data-go': index }, element('b', { class: 'xp-mark' }, nameOf(answer)), ' ', element('span', {}, answer.text))))),
    drawnBehind('Show the answer',
      element('div', { 'data-verdict': answers.indexOf(right), 'data-right': true },
        element('p', {}, element('b', {}, `${nameOf(right)} is right.`), ` ${point}`), reasoningOf(right), element('p', { class: 'xp-at' }, placeLink(read, right)),
        isShown ? undefined : codeOf(linesOf(right, [right]), () => ({ class: 'xp-line xp-lit' }))),
      answers.filter(answer => answer !== right).map(answer => element('div', { 'data-verdict': answers.indexOf(answer) }, element('p', {}, element('b', {}, `${nameOf(answer)} is not right.`), ` ${answer.why}`), reasoningOf(answer)))),
  ];
}

// ---- Parsons Problem ----

/** Checks one piece of a Parsons Problem: its line, its range, and that both lie in the shown function. Called by {@link checkParsonsProblem}. @example checkPiece(piece, 'pieces[0]', { code, source, read }, report) */
function checkPiece(piece, place, { code, source, read }, report) {
  if (!checkCitation({ ...piece, path: code.path }, place, read, report)) return;
  if (piece.endLine !== undefined) checkRange(piece, place, { lineCount: source.shown.length, most: PRACTISE_LIMITS.pieceLines }, report);
  if (piece.line < code.line || lastOf(piece) > code.endLine) report.add(`${place}.line`, `lies outside the lines ${code.line} to ${code.endLine} of code.`);
}
/** Refuses lines that no order joins: a comment, an import, and lines of two functions of which nothing says which one runs first. Called by {@link checkParsonsProblem}. @param order - What the source shows about the order of its lines. @example checkOneFunction(pieces, source.order(), report) // notes "pieces[2].line: stands in the function that begins on line 9, and pieces[0] in that of line 1. …" */
function checkOneFunction(pieces, order, report) {
  pieces.forEach((piece, index) => {
    const idle = order.idleIn(piece);
    if (idle) report.add(`pieces[${index}].line`, `holds only ${idle}, which could stand anywhere. Take a line that does something.`);
  });
  for (const [index, piece] of pieces.entries()) {
    const other = pieces.findIndex((before, at) => at < index && order.functionsApart(before, piece));
    if (other === -1) continue;
    const apart = order.functionsApart(pieces[other], piece);
    return report.add(`pieces[${index}].line`, `stands in the function that begins on line ${apart.other}, and pieces[${other}] in that of line ${apart.one}. Two functions have no order between them; take the lines of one.`);
  }
}
/** Checks that each line belongs to one piece and that no two pieces read the same. Called by {@link checkParsonsProblem}. @param sorted - The pieces in the order of the source, each with its place in the record (`at`) and its shown words (`words`). @example checkDistinctPieces(sorted, report) // notes "pieces[3].line: belongs to pieces[1] already." */
function checkDistinctPieces(sorted, report) {
  sorted.forEach((piece, index) => {
    const before = sorted[index - 1], same = sorted.findIndex(({ words }) => words === piece.words);
    if (before && piece.line <= lastOf(before)) report.add(`pieces[${piece.at}].line`, `belongs to pieces[${before.at}] already.`);
    else if (same < index) report.add(`pieces[${piece.at}]`, `reads the same as pieces[${sorted[same].at}], so nobody can tell them apart. Leave one out, or take a neighbouring line into it.`);
  });
}
/** Checks the names of the pieces and that each set speaks of pieces by these. Called by {@link checkParsonsProblem} beside the citations, so one refusal names both. @example checkPieceNames([{ id: 'a' }, { id: 'a' }], [], report) // notes "pieces[1].id: “a” stands twice." */
function checkPieceNames(pieces, anyOrder, report) {
  const ids = pieces.map(({ id }) => id), named = anyOrder.flatMap(set => set.pieces);
  ids.forEach((id, index) => { if (id !== undefined && ids.indexOf(id) < index) report.add(`pieces[${index}].id`, `“${id}” stands twice.`); });
  anyOrder.forEach((set, at) => set.pieces.forEach((id, index) => { if (!ids.includes(id)) report.add(`anyOrder[${at}].pieces[${index}]`, `“${id}” is no id of pieces.`); }));
  const twice = named.find((id, index) => named.indexOf(id) < index);
  if (twice !== undefined) report.add('anyOrder', `names “${twice}” twice; a piece belongs to one set, once.`);
}
/** Checks one set of pieces that may stand in any order: they follow one another, and the source either shows that each two of them may change places or leaves it open and the record says why. Called by {@link checkAnyOrder}. @param set - `pieces`, their ids, and `inferred`. @example checkSet(set, 'anyOrder[0]', { sorted, order }, report) // notes "anyOrder[0]: line 9 uses “answer”, which line 8 sets, so these two have one order. …" */
function checkSet({ pieces, inferred }, place, { sorted, order }, report) {
  const at = sorted.flatMap(({ id }, index) => pieces.includes(id) ? [index] : []), first = at[0];
  const between = at.findIndex((index, count) => index !== first + count);
  if (between !== -1) return report.add(`${place}.pieces`, `must name pieces that follow one another in the source, and pieces[${sorted[first + between].at}] stands between them.`);
  const pairs = at.flatMap(earlier => at.filter(later => later > earlier).map(later => [sorted[earlier], sorted[later]]));
  const orders = pairs.map(([earlier, later]) => ({ earlier, later, ...order.between(earlier, later) }));
  for (const { kind, because } of orders) if (kind === 'bound') report.add(place, `${because}, so these two have one order. Leave one of them out of the set.`);
  const open = inferred === undefined && orders.find(({ kind }) => kind === 'open');
  if (open) report.add(place, `the source does not show that lines ${open.earlier.line} and ${open.later.line} may change places. Say in “inferred” why their order does not matter, or leave the set out.`);
}
/** Checks the sets of pieces that may stand in any order. Called by {@link checkParsonsProblem}. @example checkAnyOrder([{ pieces: ['doors', 'windows'] }], { sorted, order }, report) */
function checkAnyOrder(anyOrder, read, report) {
  anyOrder.forEach((set, index) => checkSet(set, `anyOrder[${index}]`, read, report));
  if (setsOf(read.sorted, anyOrder).every(set => set === 0)) report.add('anyOrder', 'holds every line, so every order would be right. Take a line that has its place, or leave the figure out.');
}
/** The pieces in the order of the source, each with its place in the record and its lines as the figure shows them: the indentation all of them share taken off. Called by {@link checkParsonsProblem} and {@link drawParsonsProblem}. @example sortedPieces([{ line: 9 }, { line: 8 }], shown)[0].at // => 1 */
function sortedPieces(pieces, shown) {
  const sorted = pieces.map((piece, at) => ({ ...piece, at })).toSorted((one, other) => one.line - other.line);
  // Read as one text, so a nested line keeps its place to the right.
  const lines = sorted.flatMap(piece => shown.slice(piece.line - 1, lastOf(piece)).map((line, index) => ({ line, piece, has: index ? undefined : piece.has })));
  const texts = shownLinesOf(lines.map(({ line }) => line), 1, lines.length, lines.map(({ has }, index) => ({ line: index + 1, has })));
  return sorted.map(piece => ({ ...piece, words: texts.filter((_text, index) => lines[index].piece === piece).map(({ text }) => text).join('\n') }));
}
/** The set each piece stands in, by the place of its first piece: pieces that may stand in any order share one. Called by {@link checkAnyOrder} and {@link drawParsonsProblem}. @example setsOf([{ id: 'a' }, { id: 'b' }, {}], [{ pieces: ['a', 'b'] }]) // => [0, 0, 2] */
const setsOf = (sorted, anyOrder) => sorted.map(({ id }, index) => {
  const set = anyOrder.find(({ pieces }) => pieces.includes(id));
  return set ? sorted.findIndex(piece => set.pieces.includes(piece.id)) : index;
});
/** A number that a text always gives, for an order nobody chose. Called by {@link mixedOrder}. @example mixOf('a') === mixOf('a') // => true */
const mixOf = text => [...text].reduce((mix, sign) => Math.imul(mix ^ sign.codePointAt(0), 16_777_619) >>> 0, 2_166_136_261);
/** Mixes the pieces: the same way for every reader, and never into an order that is right. Called by {@link drawParsonsProblem}. @param sorted - The pieces in the order of the source. @param sets - Their sets ({@link setsOf}). @returns The places of the pieces in the order they are shown. @example mixedOrder(sorted, [0, 1, 2]) // => [2, 0, 1] */
function mixedOrder(sorted, sets) {
  const mixed = sorted.map(({ words }, index) => ({ index, mix: mixOf(words) })).toSorted((one, other) => one.mix - other.mix || one.index - other.index).map(({ index }) => index);
  // Turned until a piece that has its place later stands first, at the latest.
  return mixed.map((_index, by) => [...mixed.slice(by), ...mixed.slice(0, by)]).find(order => firstWrongPlace(order.map(index => sets[index])) !== -1);
}
/** Checks what the fields of a Parsons Problem say together. Called once every field has its form. @example checkParsonsProblem(record, read, report) */
function checkParsonsProblem({ code, pieces, anyOrder = [] }, read, report) {
  const source = checkShownCode(code, PRACTISE_LIMITS.functionLines, read, report);
  if (!source) return;
  pieces.forEach((piece, index) => checkPiece(piece, `pieces[${index}]`, { code, source, read }, report));
  checkPieceNames(pieces, anyOrder, report);
  // The order is read from the cited lines, so each has to be right first.
  if (report.problems.length) return;
  const sorted = sortedPieces(pieces, source.shown), order = source.order();
  checkOneFunction(pieces, order, report);
  checkDistinctPieces(sorted, report);
  if (!report.problems.length) checkAnyOrder(anyOrder, { sorted, order }, report);
}
/** Draws which lines may stand in any order, with the reason of the record where the source does not show it. Called by {@link drawParsonsProblem}. @example drawnFree({ pieces: ['doors', 'windows'] }, sorted) // draws "Lines 8 and 9 may stand in any order among themselves." */
const drawnFree = (set, sorted) => element('p', {}, `Lines ${sorted.filter(({ id }) => set.pieces.includes(id)).map(({ line }) => line).join(', ').replace(/, (\d+)$/, ' and $1')} may stand in any order among themselves.`, reasoningOf(set));
/** Draws one line of a Parsons Problem with its place and its buttons. Called by {@link drawParsonsProblem}. @example drawnPiece('return name', { place: 0, index: 3, set: 3 }) */
const drawnPiece = (words, { place, index, set }) => element('li', { 'data-piece': index, 'data-set': set },
  element('span', { class: 'xp-grip', 'data-control': true, hidden: true, 'aria-hidden': 'true' }, '⋮⋮'), markOf(place), element('code', {}, words),
  element('span', { class: 'xp-moves', 'data-control': true, hidden: true }, [[-1, 'up', '↑'], [1, 'down', '↓']].map(([by, way, sign]) => element('button', { type: 'button', 'data-move': by, 'aria-label': `Move ${way}: ${words.trim().split('\n')[0]}` }, sign))));
/**
 * Draws a Parsons Problem: what the lines do, the lines in a mixed order, and behind them their order in the source with the reason of each.
 * Called for its records.
 * @example drawParsonsProblem(record, read)
 */
function drawParsonsProblem({ point, task, code, pieces, anyOrder = [] }, read) {
  const sorted = sortedPieces(pieces, read.sourceOf(code.path).shown), sets = setsOf(sorted, anyOrder);
  return [
    element('p', { class: 'xp-task' }, task),
    element('ol', { class: 'xp-pieces' }, mixedOrder(sorted, sets).map((index, place) => drawnPiece(sorted[index].words, { place, index, set: sets[index] }))),
    element('p', { class: 'xp-bar', 'data-control': true, hidden: true }, element('button', { type: 'button', 'data-act': 'check' }, 'Check'), element('button', { type: 'button', 'data-act': 'show' }, 'Show the order')),
    element('p', { class: 'xp-judged', 'data-verdict': true }),
    drawnBehind('Show the right order',
      element('p', {}, point),
      element('ol', { class: 'xp-notes xp-reasons' }, sorted.map((piece, index) => element('li', { 'data-ground': index },
        element('span', {}, markOf(index), ' ', element('code', {}, piece.words), ' ', element('span', { 'data-why': true }, piece.why)),
        element('span', { class: 'xp-at' }, placeLink(read, { path: code.path, line: piece.line }, `line ${piece.line}`)), reasoningOf(piece)))),
      anyOrder.map(set => drawnFree(set, sorted))),
    element('p', { class: 'xp-at xp-checked' }, 'Checked against the order in ', placeLink(read, code), anyOrder.length ? '. Lines that may stand in any order are taken in any order.' : '.'),
  ];
}

// ---- Scene Player ----

/** Checks what one thing holds. Called by {@link holding}. */
const heldText = textOf(PRACTISE_LIMITS.held);
/** Checks what the things of a scene hold: an object that gives a thing's id its text. The ids are compared later ({@link checkScenePlayer}). Used in {@link PRACTISE_KINDS}. @example holding({ cache: 1 }, 'scenes[0].holds', report) // notes "scenes[0].holds.cache: must be a text of 1 to 40 characters." */
const holding = Object.assign((value, place, report) => {
  if (!isRecord(value) || !Object.keys(value).length) return report.add(place, 'must be an object that gives a thing’s id the text it holds from this scene on.');
  for (const [id, text] of Object.entries(value)) heldText(text, `${place}.${excerptOf(id)}`, report);
}, { named: heldText });
/** Gives each scene what every thing holds in it and which things it is about: those an arrow touches and those that hold something new. What a thing holds stays until another scene changes it. Called by {@link checkScenePlayer} and {@link drawScenePlayer}. @example picturesOf([{ holds: { cache: 'v1' } }, { arrows: [] }])[1].held.get('cache') // => 'v1' */
function picturesOf(scenes) {
  let held = new Map();
  return scenes.map(({ arrows = [], holds = {} }) => {
    const changed = Object.entries(holds).filter(([id, text]) => held.get(id) !== text);
    held = new Map([...held, ...changed]);
    return { arrows, held, about: new Set([...arrows.flatMap(({ from, to }) => [from, to]), ...changed.map(([id]) => id)]) };
  });
}
/** Checks that a scene names only things of the figure. Called by {@link checkScenePlayer}. @example checkSceneThings({ arrows: [{ from: 'a', to: 'x' }] }, new Set(['a']), 'scenes[0]', report) // notes "scenes[0].arrows[0].to: “x” is no id of things." */
function checkSceneThings({ arrows = [], holds = {} }, ids, place, report) {
  arrows.forEach((arrow, index) => { for (const end of ['from', 'to']) if (!ids.has(arrow[end])) report.add(`${place}.arrows[${index}].${end}`, `“${arrow[end]}” is no id of things.`); });
  for (const id of Object.keys(holds)) if (!ids.has(id)) report.add(`${place}.holds.${excerptOf(id)}`, 'is no id of things.');
}
/** Checks what the fields of a Scene Player say together. Called once every field has its form. @example checkScenePlayer(record, read, report) */
function checkScenePlayer({ things, scenes }, read, report) {
  const ids = checkDistinctIds(things, 'things', report), pictures = picturesOf(scenes);
  things.forEach((thing, index) => checkCitation(thing, `things[${index}]`, read, report));
  scenes.forEach((scene, index) => {
    checkCitation(scene, `scenes[${index}]`, read, report);
    checkSceneThings(scene, ids, `scenes[${index}]`, report);
    if (!pictures[index].about.size) report.add(`scenes[${index}]`, 'changes nothing in the picture. Give it an arrow or what a thing now holds, or say its sentence in the scene before.');
  });
  things.forEach(({ id }, index) => { if (!pictures.some(({ about }) => about.has(id))) report.add(`things[${index}].id`, `no scene has an arrow at “${id}” or says what it holds; take the thing out.`); });
}
/** Draws the picture of one scene: the things side by side with what each holds, and below them an arrow for each thing that passes. Called by {@link drawScenePlayer}. @example drawPicture(things, picturesOf(scenes)[0]) */
function drawPicture(things, { arrows, held, about }) {
  const columnOf = id => things.findIndex(thing => thing.id === id), labelOf = id => things[columnOf(id)].label;
  const classOf = ({ from, to }) => `xp-from-${columnOf(from)} xp-to-${columnOf(to)}${from === to ? ' xp-inside' : columnOf(from) > columnOf(to) ? ' xp-back' : ''}`;
  return element('div', { class: `xp-stage xp-parts-${things.length}` },
    element('div', { class: 'xp-things' }, things.map(({ id, label }) => element('div', { class: about.has(id) ? 'xp-thing xp-on' : 'xp-thing' }, element('b', {}, wrappable(label, 8)), held.has(id) ? element('span', {}, ' ', held.get(id)) : undefined))),
    arrows.map(arrow => element('div', { class: `xp-lanes xp-way ${classOf(arrow)}` },
      element('span', { class: 'xp-passes' }, element('span', {}, arrow.label, element('span', { class: 'sr-only' }, arrow.from === arrow.to ? `, in ${labelOf(arrow.from)}. ` : `, ${labelOf(arrow.from)} to ${labelOf(arrow.to)}. `))), element('span', { class: 'xp-arrow' }))));
}
/** Draws a Scene Player: every scene with its picture, its sentence and its line, one below the other until the script shows one at a time. Called for its records. @example drawScenePlayer(record, read) */
function drawScenePlayer({ things, scenes }, read) {
  const pictures = picturesOf(scenes);
  return [
    element('p', { class: 'xp-bar', 'data-control': true, hidden: true },
      element('button', { type: 'button', 'data-move': -1 }, 'Back'), element('button', { type: 'button', 'data-move': 1 }, 'Next'), element('button', { type: 'button', 'data-act': 'play' }, 'Play'),
      element('span', { 'data-count': true }, `Scene 1 of ${scenes.length}`)),
    element('div', { class: 'xp-panels' }, scenes.map((scene, index) => element('div', { class: 'xp-panel xp-scene', 'data-panel': index },
      drawPicture(things, pictures[index]),
      element('p', { class: 'xp-tell' }, markOf(index), ' ', element('span', {}, scene.text)), reasoningOf(scene),
      element('p', { class: 'xp-at' }, placeLink(read, scene)),
      codeOf(shownLinesOf(read.sourceOf(scene.path).shown, scene.line, scene.line, [scene]), () => ({ class: 'xp-line xp-lit' }))))),
    element('p', { class: 'xp-at' }, things.flatMap((thing, index) => [index ? ' · ' : '', `${thing.label}: `, placeLink(read, thing)])),
  ];
}

// ---- Scrollytelling ----

/** Checks what the fields of a Scrollytelling say together. Called once every field has its form. @example checkScrollytelling(record, read, report) */
function checkScrollytelling({ parts }, read, report) {
  parts.forEach((part, index) => {
    const place = `parts[${index}]`, source = checkCitation(part, place, read, report);
    if (source && part.endLine !== undefined) checkRange(part, place, { lineCount: source.shown.length, most: CODE_LIMITS.step }, report);
  });
}
/** Gives what draws the lines beside the text while a part is read, its own lit: one piece for all parts where they lie close together in one file, so that only the light moves; else the part's lines with a few around them. In the one piece those few are marked, because a page shows no more of a piece that is higher than its view ({@link fitCode}). Called by {@link drawScrollytelling}. @example besideOf(parts, read)(parts[0]) */
function besideOf(parts, read) {
  const first = Math.min(...parts.map(({ line }) => line)), last = Math.max(...parts.map(lastOf));
  const isOnePiece = parts.every(({ path }) => path === parts[0].path) && last - first < PRACTISE_LIMITS.fixedLines;
  if (!isOnePiece) return part => codeAround(read, part);
  const lines = shownLinesOf(read.sourceOf(parts[0].path).shown, first, last, parts);
  const classOf = (part, number) => {
    const away = Math.max(part.line - number, number - lastOf(part));
    return away <= 0 ? 'xp-line xp-lit' : away <= CODE_LIMITS.around ? 'xp-line xp-near' : 'xp-line';
  };
  return part => codeOf(lines, number => ({ class: classOf(part, number) }));
}
/** Draws a Scrollytelling: every part with its text and its own lines, one below the other; the script keeps the lines in one place beside the text. Called for its records. @example drawScrollytelling(record, read) */
function drawScrollytelling({ parts }, read) {
  const drawBeside = besideOf(parts, read);
  return [element('ol', { class: `xp-story xp-parts-${parts.length}` }, parts.map((part, index) => element('li', { 'data-part': index },
    element('div', { class: 'xp-told' }, element('span', { class: 'xp-press', 'data-press': true, 'data-go': index }, markOf(index), ' ', element('b', {}, part.heading)), element('p', {}, part.text), reasoningOf(part)),
    element('div', { class: 'xp-beside' }, element('p', { class: 'xp-at' }, placeLink(read, part)), drawBeside(part)))))];
}

// ---- The page script: it orders, marks and hides what is printed ----

/** The first place of an order whose line belongs to a later one, or -1 for an order that is right. Called by {@link mixedOrder} and, in a page, by {@link checkOrder}. @param sets - The set of the line at each place; lines of one set may stand in any order. @example firstWrongPlace([0, 2, 1]) // => 1 */
function firstWrongPlace(sets) {
  const right = sets.toSorted((one, other) => one - other);
  return sets.findIndex((set, place) => set !== right[place]);
}
/** Opens or closes what stands behind the reader's answer. The script decides when, so the reader's own way to open it goes. Called by {@link operateQuiz} and the functions of a Parsons Problem. @example setOpen(figure.querySelector('details'), false) */
function setOpen(details, isOpen) {
  details.firstElementChild.hidden = true;
  details.hidden = !isOpen;
  details.open = isOpen;
}
/** Shows why the chosen answer is right or wrong, the right answer and its line. Called by {@link operateQuiz} for a press. @example showVerdict(figure, { buttons, verdicts, right: 1 }, 0) */
function showVerdict(figure, { buttons, verdicts, right }, chosen) {
  const [first, last] = [verdicts[chosen], verdicts[right]];
  buttons.forEach((button, index) => {
    button.setAttribute('aria-pressed', String(index === chosen));
    button.classList.toggle('xp-right', index === right);
    button.classList.toggle('xp-wrong', index === chosen && index !== right);
  });
  for (const verdict of verdicts) verdict.hidden = ![first, last].includes(verdict);
  // The reason of the pressed answer comes first.
  if (first !== last) last.before(first);
  for (const line of figure.querySelectorAll('[data-note]')) line.classList.add('xp-lit');
  setOpen(figure.querySelector('details'), true);
  figure.querySelector('[data-said]').textContent = [...new Set([first, last])].map(verdict => verdict.firstElementChild.textContent).join(' ');
}
/** Lets the reader choose an answer of a Quiz; another press shows the reason of another one. Called by {@link startPractising}. @returns Whether the printed figure is one the script may operate. @example operateQuiz(figure) // => true */
function operateQuiz(figure) {
  const texts = [...figure.querySelectorAll('[data-press]')], printed = [...figure.querySelectorAll('[data-verdict]')];
  const verdicts = printed.toSorted((one, other) => one.dataset.verdict - other.dataset.verdict), right = verdicts.findIndex(verdict => 'right' in verdict.dataset);
  if (!holdsParts(figure, ['[data-said]', 'details > summary:first-child', '[data-right]']) || !isCounted(texts, 'go') || !isCounted(verdicts, 'verdict') || texts.length !== verdicts.length) return false;
  const buttons = texts.map(toButton);
  buttons.forEach((button, index) => button.addEventListener('click', () => showVerdict(figure, { buttons, verdicts, right }, index)));
  setOpen(figure.querySelector('details'), false);
  return true;
}
/** Writes the places anew after the lines of a Parsons Problem, or its reasons, changed their order. Called by {@link movedRow}, {@link showOrder} and {@link operateParsons}. @example numberPlaces(list) */
function numberPlaces(list) {
  [...list.children].forEach((row, place, rows) => {
    row.querySelector('.xp-mark').textContent = place + 1;
    // The end keeps the keyboard's place: a disabled button would lose it.
    for (const button of row.querySelectorAll('[data-move]')) button.setAttribute('aria-disabled', String(!(place + Number(button.dataset.move) in rows)));
  });
}
/** Says something about the order of the lines, for the eye and for a screen reader. Called by {@link checkOrder}, {@link showOrder} and {@link movedRow}. @example tell(ui, 'Every line stands right.') */
function tell({ verdict, said }, sentence) {
  verdict.textContent = sentence;
  said.textContent = sentence;
}
/** Moves a line one place up or down by moving its neighbour, so the line keeps the focus and the pointer. What the last check said of the whole order goes; its reason stays, because it still holds. Called by {@link operateParsons} and {@link dragRows}. @returns Whether there was a place to move to. @example movedRow(ui, row, -1) // => true */
function movedRow(ui, row, by) {
  const neighbour = by < 0 ? row.previousElementSibling : row.nextElementSibling;
  if (!neighbour) return false;
  row[by < 0 ? 'after' : 'before'](neighbour);
  numberPlaces(ui.list);
  for (const { classList } of ui.list.children) classList.remove('xp-right');
  setOpen(ui.details, false);
  tell(ui, ui.why);
  ui.said.textContent = `The line stands at place ${row.querySelector('.xp-mark').textContent} of ${ui.list.children.length} now.`;
  return true;
}
/** Shows that the order is right, with the reason of each line in the order the lines stand in. Called by {@link checkOrder} and for **Show the order**. @example showOrder(ui, 'Every line stands right.') */
function showOrder(ui, sentence) {
  for (const { classList } of ui.list.children) {
    classList.remove('xp-wrong');
    classList.add('xp-right');
  }
  ui.reasons.append(...[...ui.list.children].map(row => ui.notes[row.dataset.piece]));
  numberPlaces(ui.reasons);
  ui.why = '';
  setOpen(ui.details, true);
  tell(ui, sentence);
}
/** Answers the reader's order: right, or the first place that is not, with the reason of the line that stands there. Called for **Check**. @example checkOrder(ui) */
function checkOrder(ui) {
  const rows = [...ui.list.children], wrong = firstWrongPlace(rows.map(row => Number(row.dataset.set)));
  if (wrong === -1) return showOrder(ui, 'Every line stands right.');
  rows.forEach((row, place) => {
    row.classList.toggle('xp-right', place < wrong);
    row.classList.toggle('xp-wrong', place === wrong);
  });
  ui.why = ui.notes[rows[wrong].dataset.piece].querySelector('[data-why]').textContent;
  tell(ui, `${['', 'Place 1 is right. '][wrong] ?? `Places 1 to ${wrong} are right. `}The line at place ${wrong + 1} comes later in the source. ${ui.why}`);
}
/** The line of a Parsons Problem that a press of the pointer takes hold of: a mouse takes the whole line, a finger its grip, so the page still moves under a finger. Called by {@link dragRows}. @returns The line, or nothing for a press that is meant for a button. @example grippedRow(event) // => <li> */
function grippedRow({ button, pointerType, target }) {
  if (button || target.closest('button')) return null;
  return pointerType === 'mouse' || target.closest('.xp-grip') ? target.closest('li') : null;
}
/** Lets the pointer drag a line of a Parsons Problem to another place. Called by {@link operateParsons}. @example dragRows(ui) */
function dragRows(ui) {
  let held, pointer;
  const middleOf = row => row.getBoundingClientRect().top + row.offsetHeight / 2;
  const follow = ({ clientY, pointerId }) => {
    if (pointerId !== pointer) return;
    while (held?.previousElementSibling && clientY < middleOf(held.previousElementSibling)) movedRow(ui, held, -1);
    while (held?.nextElementSibling && clientY > middleOf(held.nextElementSibling)) movedRow(ui, held, 1);
  };
  const release = ({ pointerId }) => {
    if (pointerId !== pointer) return;
    held.classList.remove('xp-held');
    held = pointer = undefined;
  };
  ui.list.addEventListener('pointerdown', event => {
    // A second finger takes no line while the first one holds one.
    const row = held ? null : grippedRow(event);
    if (!row) return;
    // No text is marked while a line is dragged.
    event.preventDefault();
    held = row;
    pointer = event.pointerId;
    held.classList.add('xp-held');
    held.setPointerCapture(event.pointerId);
  });
  ui.list.addEventListener('pointermove', follow);
  for (const end of ['pointerup', 'pointercancel', 'lostpointercapture']) ui.list.addEventListener(end, release);
}
/** Lets the reader order the lines of a Parsons Problem by the buttons of a line or by dragging it, check them, or see the order. Called by {@link startPractising}. @returns Whether the printed figure is one the script may operate. @example operateParsons(figure) // => true */
function operateParsons(figure) {
  const PARTS = { list: '.xp-pieces', details: 'details', reasons: '.xp-reasons', verdict: '.xp-judged', said: '[data-said]' };
  const rows = [...figure.querySelectorAll('[data-piece]')].toSorted((one, other) => one.dataset.piece - other.dataset.piece), notes = [...figure.querySelectorAll('[data-ground]')];
  if (!holdsParts(figure, [...Object.values(PARTS), 'details > summary:first-child', '[data-act=check]', '[data-act=show]']) || !isCounted(rows, 'piece') || !isCounted(notes, 'ground') || rows.length !== notes.length) return false;
  const ui = { ...Object.fromEntries(Object.entries(PARTS).map(([name, selector]) => [name, figure.querySelector(selector)])), notes, why: '' };
  ui.list.addEventListener('click', ({ target }) => {
    const button = target.closest('[data-move]');
    if (button) movedRow(ui, button.closest('li'), Number(button.dataset.move));
  });
  figure.querySelector('[data-act=check]').addEventListener('click', () => checkOrder(ui));
  figure.querySelector('[data-act=show]').addEventListener('click', () => {
    ui.list.append(...rows);
    numberPlaces(ui.list);
    showOrder(ui, 'This is the order of the source.');
  });
  dragRows(ui);
  numberPlaces(ui.list);
  setOpen(ui.details, false);
  return true;
}
/** How long a scene stays while a Scene Player plays, in milliseconds: long enough to read its words. A sign of Chinese, Japanese or Korean takes twice the time of a letter. Called by {@link operateScenes}. @example readingTimeOf('It asks again.') // => 2500 */
function readingTimeOf(words) {
  return Math.max(2_500, 60 * words.replace(/[\u1100-\uffdc]/g, 'xx').length);
}
/** Walks a Scene Player: Back and Next move one scene; Play goes on by itself until the last one, only after the reader's press, and stops at Pause and at any other press. Called by {@link startPractising}. @returns Whether the printed figure is one the script may operate. @example operateScenes(figure) // => true */
function operateScenes(figure) {
  const scenes = [...figure.querySelectorAll('[data-panel]')], moves = [...figure.querySelectorAll('button[data-move]')];
  if (!holdsParts(figure, ['[data-said]', '[data-count]', '[data-act=play]']) || !isCounted(scenes, 'panel') || !scenes.every(scene => holdsParts(scene, ['.xp-stage', '.xp-tell > span']))) return false;
  const play = figure.querySelector('[data-act=play]'), wordsOf = scene => scene.querySelector('.xp-tell > span').textContent;
  let current = 0, timer;
  const show = index => {
    current = index;
    scenes.forEach((scene, at) => { scene.hidden = at !== current; });
    // The end keeps the keyboard's place: a disabled button would lose it.
    for (const button of moves) button.setAttribute('aria-disabled', String(!(current + Number(button.dataset.move) in scenes)));
    figure.querySelector('[data-count]').textContent = `Scene ${current + 1} of ${scenes.length}`;
  };
  const go = index => {
    show(index);
    figure.querySelector('[data-said]').textContent = `Scene ${current + 1} of ${scenes.length}: ${wordsOf(scenes[current])}`;
  };
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    play.textContent = 'Play';
  };
  const goOn = () => {
    go((current + 1) % scenes.length);
    stop();
    if (current === scenes.length - 1) return;
    timer = setInterval(goOn, readingTimeOf(wordsOf(scenes[current])));
    play.textContent = 'Pause';
  };
  play.addEventListener('click', () => { if (timer === undefined) goOn(); else stop(); });
  for (const button of moves) button.addEventListener('click', () => {
    stop();
    if (current + Number(button.dataset.move) in scenes) go(current + Number(button.dataset.move));
  });
  show(0);
  return true;
}
/**
 * Tells at which height of the window a text is being read: about a third below the top of what is in view. At the beginning of a page it is the top and at its end the bottom, because the first and the last lines never come to that third.
 * Called by {@link partsNow}.
 * @returns The height, and where the view begins and ends.
 * @example readingPlaceOf(figure) // => { top: 64, bottom: 664, read: 274 }
 */
function readingPlaceOf(figure) {
  let holder = figure.parentElement;
  while (holder && getComputedStyle(holder).overflowY === 'visible') holder = holder.parentElement;
  const page = figure.ownerDocument.documentElement, frame = holder ? holder.getBoundingClientRect() : { top: 0, bottom: innerHeight };
  const top = Math.max(0, frame.top), bottom = Math.min(innerHeight, frame.bottom), height = bottom - top;
  const [first, last] = (holder ? [holder.firstElementChild, holder.lastElementChild] : [page, page]).map(element => element.getBoundingClientRect());
  // How far the page has moved and can still move, each counted no further than it matters.
  const above = Math.min(0.35 * height, Math.max(0, top - first.top)), below = Math.min(0.65 * height, Math.max(0, last.bottom - bottom));
  return { top, bottom, read: top + height * above / (above + below || 1) };
}
/** Tells where the parts of a text stand now. Called by {@link operateStory}. @returns `reached`, the part at the reading place, and `inView`, whether each part can be seen. @example partsNow(figure, parts) // => { reached: 1, inView: [true, true, false] } */
function partsNow(figure, parts) {
  const { top, bottom, read } = readingPlaceOf(figure), places = parts.map(part => part.querySelector('.xp-told').getBoundingClientRect());
  return { reached: Math.max(0, places.findLastIndex(place => place.top <= read)), inView: places.map(place => place.top < bottom && place.bottom > top) };
}
/** Shows of the code beside a text only the lines near those of its part where the whole piece is higher than the view, so the lit lines can never stand below it. Called by {@link operateStory} for each new size of the view. @example fitCode(figure, parts) */
function fitCode(figure, parts) {
  const { top, bottom } = readingPlaceOf(figure);
  // Measured whole; a little less than the view, because the code begins below its upper edge.
  figure.classList.remove('xp-tall');
  figure.classList.toggle('xp-tall', parts.some(part => part.querySelector('.xp-beside').offsetHeight > 0.95 * (bottom - top)));
}
/** The heights of the window, in percent from its bottom, at which a passing part of a text makes {@link operateStory} look again: so close to each other that one always does. */
const WATCHED_HEIGHTS = [0, 20, 40, 60, 80];
/** Keeps the lines of a Scrollytelling in step with the part that is being read, or that the reader presses or reaches by the keyboard. It only observes which parts are in view and never moves the page. Called by {@link startPractising}. @returns Whether the printed figure is one the script may operate. @example operateStory(figure) // => true */
function operateStory(figure) {
  const parts = [...figure.querySelectorAll('[data-part]')], presses = [...figure.querySelectorAll('[data-press]')];
  if (!holdsParts(figure, ['[data-said]']) || !isCounted(parts, 'part') || !isCounted(presses, 'go') || !parts.every(part => holdsParts(part, ['.xp-told', '.xp-beside', '[data-press]'])) || parts.length !== presses.length) return false;
  const buttons = presses.map(toButton);
  // The part the reader chose by a press or by the keyboard, or -1 while the reading place decides.
  let chosen = -1;
  const show = current => parts.forEach((part, index) => {
    part.classList.toggle('xp-now', index === current);
    buttons[index].setAttribute('aria-current', String(index === current));
  });
  const choose = index => {
    chosen = index;
    show(index);
  };
  figure.addEventListener('focusin', ({ target }) => { if (target.closest('[data-part]')) choose(parts.indexOf(target.closest('[data-part]'))); });
  buttons.forEach((button, index) => button.addEventListener('click', () => {
    choose(index);
    figure.querySelector('[data-said]').textContent = `Part ${index + 1} of ${parts.length}: ${parts[index].querySelector('.xp-beside a').textContent}`;
  }));
  show(0);
  let measured = '';
  const look = () => {
    const { top, bottom } = readingPlaceOf(figure), size = `${figure.clientWidth} ${bottom - top}`;
    if (size !== measured) fitCode(figure, parts);
    measured = size;
    const { reached, inView } = partsNow(figure, parts), linked = parts.findIndex(part => part.querySelector('.xp-beside :focus-visible'));
    // A link beside the text keeps its part while it has the keyboard's focus: hidden, it would lose it. Any other chosen part stays until the reading place comes to it, or its text leaves the view.
    if (linked !== -1) chosen = linked;
    else if (chosen === reached || !inView[chosen]) chosen = -1;
    show(chosen === -1 ? reached : chosen);
  };
  const threshold = Array.from({ length: 21 }, (_nothing, index) => index / 20);
  for (const height of WATCHED_HEIGHTS) {
    const watch = new IntersectionObserver(look, { root: figure.ownerDocument, rootMargin: `0px 0px -${height}% 0px`, threshold });
    for (const part of parts) watch.observe(part.querySelector('.xp-told'));
  }
  addEventListener('resize', look);
  return true;
}
/** Makes the figures of this family operable. A figure is taken over only when what is printed has the form its kind needs; any other one stays as printed and readable, and one that fails to start stops no other. The last line of the script of {@link PRACTISING}. @example startPractising(document) */
function startPractising(root) {
  const operate = new Map([['quiz', operateQuiz], ['parsons-problem', operateParsons], ['scene-player', operateScenes], ['scrollytelling', operateStory]]);
  for (const figure of root.querySelectorAll('figure[data-explainer]')) {
    try { if (!operate.get(figure.dataset.explainer)?.(figure)) continue; } catch { continue; }
    figure.dataset.live = '';
    for (const control of figure.querySelectorAll('[data-control]')) control.hidden = false;
  }
}
/** Every function of the page script, each written so that it needs only the others of this list and the page. */
const PAGE_FUNCTIONS = [isCounted, holdsParts, toButton, firstWrongPlace, setOpen, showVerdict, operateQuiz, numberPlaces, tell, movedRow, showOrder, checkOrder, grippedRow, dragRows, operateParsons, readingTimeOf, operateScenes, readingPlaceOf, partsNow, fitCode, operateStory, startPractising];

/** The style of this family, beside that of `explainer-lines.mjs` and in the same colours. Printed only into a page with one of its figures. No rule needs a style attribute, and nothing moves by itself. On paper every text stands, also what the screen keeps behind an answer. */
const PRACTISE_STYLES = `
.wiki-article .codebook-explainer .xp-ask{margin:.6rem 0 .4rem;font-size:1rem;font-weight:600}.wiki-article .codebook-explainer .xp-task{margin:-.3rem 0 .6rem;font-size:1rem}
.xp-right{--tone:var(--current)}.xp-wrong{--tone:var(--changed)}.codebook-explainer :is(.xp-right,.xp-wrong){border-color:var(--tone);box-shadow:inset 3px 0 var(--tone)}.codebook-explainer :is(.xp-right,.xp-wrong) .xp-mark{background:var(--tone);color:var(--bg)}
.xp-answers li{margin:.3rem 0}.xp-answers button.xp-press{padding:.4rem .7rem;border:1px solid var(--border);border-radius:6px;background:var(--panel)}.xp-answers .xp-press>span{flex:1;min-width:0;overflow-wrap:anywhere}.codebook-explainer .xp-answers button:is(.xp-right,.xp-wrong){border-color:var(--tone)}.xp-answers button.xp-right::after{content:"✓";color:var(--tone);font-weight:700}.xp-answers button.xp-wrong::after{content:"✗";color:var(--tone);font-weight:700}
.xp-behind{margin:.6rem 0}.xp-behind summary{font-size:.875rem;color:var(--link)}.xp-behind [data-verdict]{margin:.4rem 0}
.wiki-article .codebook-explainer .xp-pieces li{display:flex;gap:.6rem;align-items:flex-start;margin:.3rem 0;padding:.35rem .6rem;border:1px solid var(--border);border-radius:6px;background:var(--panel)}.xp-pieces code{flex:1;min-width:0;padding:.1rem 0;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}.xp-pieces .xp-mark{margin-top:.1rem}
.xp-grip{align-self:stretch;margin:-.35rem -.3rem -.35rem -.6rem;padding:.35rem .3rem .35rem .6rem;color:var(--muted);touch-action:none}.xp-moves{flex:none;display:flex;gap:.3rem}.xp-moves[hidden]{display:none}.xp-moves button{width:1.8rem;height:1.6rem;padding:0;line-height:1}.xp-moves [aria-disabled=true]{color:var(--muted);border-color:transparent;background:none;cursor:default}
[data-live] .xp-pieces li{cursor:grab;user-select:none}.codebook-explainer .xp-pieces .xp-held{cursor:grabbing;border-color:var(--link);background:var(--lit)}
.wiki-article .codebook-explainer .xp-judged{margin:.6rem 0;font-size:1rem}.xp-judged:empty{display:none}.xp-reasons code{display:block;white-space:pre-wrap;overflow-wrap:anywhere}[data-live] .xp-reasons code{display:none}.wiki-article .codebook-explainer .xp-checked{color:var(--muted)}
.xp-scene{padding-block:.2rem .6rem}:not([data-live])>.xp-panels .xp-scene+.xp-scene{border-top:1px solid var(--border);padding-top:.8rem}
.xp-things{display:grid;grid-template-columns:repeat(var(--parts),minmax(0,1fr))}.xp-thing{margin:0 .25rem;padding:.4rem .5rem;border:1px solid var(--border);border-radius:6px;background:var(--panel);text-align:center;font-size:.8rem;line-height:1.35;overflow-wrap:anywhere}.xp-thing>span{display:block;color:var(--muted)}.xp-thing.xp-on{border-color:var(--link);background:var(--lit)}.xp-thing.xp-on>span{color:var(--text)}
.xp-way{display:grid;grid-template-columns:repeat(var(--parts),minmax(0,1fr));padding:.5rem 0 1rem}.xp-passes{grid-column:calc(min(var(--from),var(--to)) + 1)/calc(max(var(--from),var(--to)) + 2);text-align:center;font-size:.8rem;line-height:1.35;overflow-wrap:anywhere}.xp-passes>span{padding:0 .3rem;background:var(--bg)}.codebook-explainer .xp-way .xp-arrow{--ink:var(--link);top:auto;bottom:.4rem}
.wiki-article .codebook-explainer .xp-tell{display:flex;gap:.6rem;align-items:baseline;margin-top:.5rem;font-size:1rem}[data-live] .xp-tell .xp-mark{display:none}
.xp-parts-7{--parts:7}.xp-parts-8{--parts:8}.xp-story li{padding-block:.3rem .7rem}.xp-story .xp-press{font-size:1rem}.xp-told{padding:.2rem .7rem}.xp-beside .xp-line:not(.xp-lit){display:none;color:var(--muted)}[data-live] .xp-now .xp-told{box-shadow:inset 3px 0 var(--link);background:var(--lit)}.xp-now .xp-mark{background:var(--link);color:var(--bg)}
@container (max-width:28rem){.xp-pieces .xp-moves{flex-direction:column}.xp-thing{margin:0 .1rem;padding:.3rem .15rem;font-size:.7rem}.xp-passes{font-size:.75rem}}
@media screen{@container (min-width:40rem){[data-live] .xp-story{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);column-gap:1.4rem}[data-live] .xp-story li{display:contents}[data-live] .xp-told{grid-column:1;align-self:start;margin-bottom:1.2rem;padding-block:.5rem}[data-live] .xp-beside{grid-column:2;grid-row:1/span var(--parts);position:sticky;top:.8rem;align-self:start}[data-live] li:not(.xp-now) .xp-beside{visibility:hidden}[data-live] .xp-beside .xp-line{display:block}[data-live].xp-tall .xp-beside .xp-line:not(.xp-lit,.xp-near){display:none}}}
@media print{.xp-behind,.xp-behind [data-verdict]{display:block!important}.xp-behind::details-content{content-visibility:visible;height:auto}.codebook-explainer .xp-scene{grid-area:auto}.codebook-explainer .xp-scene[hidden]{visibility:visible}}
`.trim();

// ---- The family ----

/** Ends the drawing of a kind with the sentence for a page without its script and the place where the script speaks. Used in {@link PRACTISE_KINDS}. @example withEnd(drawQuiz)(record, read) */
const withEnd = draw => (record, read) => [...draw(record, read), ...drawnEnd()];
/** The kinds of this family by their name on the Explainer Pattern page. */
const PRACTISE_KINDS = new Map([
  ['quiz', {
    isAnsweredFirst: true,
    fields: {
      question: textOf(TEXT_LIMITS.note), code: optional(objectOf(CODE_FIELDS)),
      right: objectOf({ text: textOf(PRACTISE_LIMITS.answer), ...CITED_FIELDS, ...INFERRED_FIELD }),
      wrong: listOf(1, 4, { text: textOf(PRACTISE_LIMITS.answer), why: textOf(TEXT_LIMITS.note), ...INFERRED_FIELD }),
    },
    check: checkQuiz, draw: withEnd(drawQuiz), explanationOf: ({ question, wrong }) => [question, ...wrong.map(({ why }) => why)],
  }],
  ['parsons-problem', {
    isAnsweredFirst: true,
    fields: {
      task: textOf(TEXT_LIMITS.note), code: objectOf(CODE_FIELDS),
      pieces: listOf(3, 8, { id: optional(identifier), line: lineNumber, has: textOf(TEXT_LIMITS.piece), endLine: optional(lineNumber), why: textOf(TEXT_LIMITS.note), ...INFERRED_FIELD }),
      anyOrder: optional(listOf(1, 3, { pieces: listForm(2, 6, identifier), ...INFERRED_FIELD })),
    },
    check: checkParsonsProblem, draw: withEnd(drawParsonsProblem), explanationOf: ({ task, pieces }) => [task, ...pieces.map(({ why }) => why)],
  }],
  ['scene-player', {
    fields: {
      things: listOf(2, 5, { id: identifier, label: textOf(TEXT_LIMITS.part), ...CITED_FIELDS }),
      scenes: listOf(3, 12, { text: textOf(TEXT_LIMITS.note), ...CITED_FIELDS, arrows: optional(listOf(1, 3, { from: identifier, to: identifier, label: textOf(TEXT_LIMITS.step) })), holds: optional(holding), ...INFERRED_FIELD }),
    },
    check: checkScenePlayer, draw: withEnd(drawScenePlayer), explanationOf: ({ scenes }) => scenes.map(({ text }) => text),
  }],
  ['scrollytelling', {
    fields: { parts: listOf(3, 8, { heading: textOf(PRACTISE_LIMITS.heading), text: textOf(PRACTISE_LIMITS.told), ...CITED_FIELDS, endLine: optional(lineNumber), ...INFERRED_FIELD }) },
    check: checkScrollytelling, draw: withEnd(drawScrollytelling), explanationOf: ({ parts }) => parts.map(({ text }) => text),
  }],
]);
/** The family as `explainer-families.mjs` lists it. */
export const PRACTISING = {
  module: 'explainer-practising.mjs', reference: 'explainer-practising.md', since: 3,
  kinds: PRACTISE_KINDS, styles: PRACTISE_STYLES, script: () => pageScriptOf([`const WATCHED_HEIGHTS = ${JSON.stringify(WATCHED_HEIGHTS)};`], PAGE_FUNCTIONS, 'startPractising(document);'),
};
