/**
 * The first family of Explainer Patterns, drawn from cited lines: Decision Table, Code Step Tour and Numbered Callouts.
 *
 * Each names lines of the source; Codebook reads them, checks what the record says against them where the lines tell it, and prints them. The page script only changes attributes of what is printed.
 * Its style and its script are printed into every page that holds a figure, because the style holds what all figures share; the script leaves the figures of other families alone.
 * Listed in `explainer-families.mjs`.
 */
import { ANY_NUMBER, checkCitation, checkDistinctIds, checkPlace, checkRange, CITED_FIELDS, CODE_LIMITS, codeAround, codeOf, cutNote, drawnEnd, element, excerptOf, holdsParts, identifier, INFERRED_FIELD, isCited, isCounted, isRecord, lineNumber, listOf, marked, markOf, MOST_LANES, newerField, objectOf, optional, pageScriptOf, PLACE_FIELDS, placeLink, reasoningOf, shownLinesOf, TEXT_LIMITS, textOf, toButton, WHOLE_PART, wrappable } from './explainer-kit.mjs';

// ---- Decision Table ----

/** The most conditions of a Decision Table. Each one more doubles the combinations that the check and the page go through and that a reader has to keep apart; six make 64. A rule with more is refused with this number, and two tables tell it better. */
const MOST_CONDITIONS = 6;
/** Checks the answers of a table's row: each condition's id with true, false or "any". The ids are compared later ({@link checkDecisionTable}). Used in {@link LINE_KINDS}. @example answers({ signedIn: 'yes' }, 'when', report) // notes "when.signedIn: must be true, false or "any"." */
const answers = (value, place, report) => {
  if (!isRecord(value)) return report.add(place, 'must be an object that gives each condition’s id true, false or "any".');
  for (const [id, answer] of Object.entries(value)) if (![true, false, 'any'].includes(answer)) report.add(`${place}.${id}`, 'must be true, false or "any".');
};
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
/**
 * Checks the one case in which the cited line itself says when it returns: a row cites a return behind a condition of its own line, and that condition is the piece a condition of the table cites. Every other branch the author has to read.
 * Called by {@link checkDecisionTable} once every citation holds.
 * @example checkBranches(record, read, report) // notes "rows[1].when.ok: must be true, because may.ts:3 returns there only when the piece cited by conditions[0] is true."
 */
function checkBranches({ conditions, rows }, read, report) {
  rows.forEach((row, index) => conditions.forEach((condition, at) => {
    // Nothing returns in a case that cannot happen; its line shows why.
    if (row.cannotHappen) return;
    const flow = read.sourceOf(row.path).flow();
    // The same words in another function can mean something else.
    if (condition.path !== row.path || flow.functionAt(condition.line)?.firstLine !== flow.functionAt(row.line)?.firstLine) return;
    const needed = flow.truthNeededBy(row, condition.has);
    if (needed !== undefined && row.when[condition.id] !== needed) report.add(`rows[${index}].when.${condition.id}`, `must be ${needed}, because ${row.path}:${row.line} returns there only when the piece cited by conditions[${at}] is ${needed}.`);
  }));
}
/** Checks what a row says of its case: a result with the line that gives it, or that the case cannot happen, with the line that shows it or with the reason. Called by {@link checkDecisionTable}. @example checkRowResult({ when: {} }, 'rows[0]', read, report) // notes "rows[0].result: is missing; …" */
function checkRowResult(row, place, read, report) {
  if (row.cannotHappen === undefined && row.result === undefined) return report.add(`${place}.result`, 'is missing; say what happens then, or write "cannotHappen": true for a case that never comes.');
  if (row.cannotHappen && row.result !== undefined) return report.add(`${place}.result`, 'must be left out of a case that cannot happen; say in “inferred” why it cannot.');
  if (row.cannotHappen) return checkPlace(row, place, read, report);
  if (isCited(row)) return checkCitation(row, place, read, report);
  report.add(place, 'needs path, line and has: the line that gives this result.');
}
/** Checks what the fields of a Decision Table say together. Called once every field has its form. @example checkDecisionTable(record, read, report) */
function checkDecisionTable(record, read, report) {
  const ids = checkDistinctIds(record.conditions, 'conditions', report);
  record.conditions.forEach((condition, index) => checkCitation(condition, `conditions[${index}]`, read, report));
  record.rows.forEach((row, index) => {
    checkRowResult(row, `rows[${index}]`, read, report);
    checkRowAnswers(row.when, ids, `rows[${index}].when`, report);
  });
  // Combinations are counted, and branches compared, only over rows that name every condition and cite the right lines.
  if (report.problems.length) return;
  checkEveryCombination(record, report);
  checkBranches(record, read, report);
}

// ---- Numbered Callouts ----

/** Checks what the fields of Numbered Callouts say together. Called once every field has its form. @example checkNumberedCallouts(record, read, report) */
function checkNumberedCallouts({ code, callouts }, read, report) {
  const source = read.sourceOf(code.path);
  if (!source) return report.add('code.path', `“${excerptOf(code.path)}” is no file of the source index (includedSources).`);
  checkRange(code, 'code', { lineCount: source.shown.length }, report);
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

/** Whether the cited lines of a step call a function, so it is entered again. A call in another file counts too, unless the name can mean only a function of that file. Called by {@link reachAfter}. @example isCalledBy({ path: 'a.ts', line: 3, has: 'load(' }, { name: 'load', path: 'a.ts' }, read) // => true */
function isCalledBy(step, { name, path }, read) {
  if (name === undefined) return false;
  const flow = read.sourceOf(step.path).flow();
  return flow.isCallIn(step, name) && (step.path === path || !flow.isOnlyItsOwn(name));
}
/** Whether a line lies in a range of lines. Called by {@link isElsewhereIn} and {@link holderOf}. @example isWithin(3, { firstLine: 3, lastLine: 5 }) // => true */
const isWithin = (line, { firstLine, lastLine }) => line >= firstLine && line <= lastLine;
/** Whether a cited line is another line of the function that was left. Until the function goes on, a line inside the returned expression still belongs to the statement that left it; an arrow function without braces (`(text) => send(text)`) runs later, as every inner function does. Called by {@link reachAfter}. @example isElsewhereIn({ path: 'a.ts', line: 9, has: 'close()' }, left, left.exit.handlers, read) // => true */
function isElsewhereIn(step, { path: leftPath, firstLine, exit }, reach, read) {
  const flow = read.sourceOf(step.path).flow();
  if (step.path !== leftPath || flow.functionAt(step.line)?.firstLine !== firstLine || flow.isInPlainArrow(step)) return false;
  return reach !== exit.handlers || !isWithin(step.line, { firstLine: exit.line, lastLine: exit.lastLine });
}
/** The lines of a function that was left which hold a later step: `behind` for a line of it no path reaches, and undefined for a line of another function. Called by {@link reachAfter}. @example holderOf({ path: 'a.ts', line: 9 }, left.exit.handlers, left, read) // => 'behind' */
const holderOf = (later, reach, left, read) => isElsewhereIn(later, left, reach, read) ? reach.find(lines => isWithin(later.line, lines)) ?? 'behind' : undefined;
/**
 * Tells where a function that an earlier step has ended can go on once a later step ran.
 * Called by {@link stepBehindExit}.
 * @param reach - The lines that could follow so far: at first the `catch` and `finally` around the statement (`exit.handlers`).
 * @param left - The function, and the file and the statement it was left in (`path`, `exit`).
 * @returns The lines that can follow now; `behind` for a line no path reaches from there, `anywhere` when the later step calls the function or stands in a `try` that a loop begins again.
 * @example reachAfter({ path: 'a.ts', line: 9, has: 'close()' }, left.exit.handlers, left, read) // => 'behind'
 */
function reachAfter(later, reach, left, read) {
  const held = holderOf(later, reach, left, read);
  if (held === 'behind') return held;
  if (held?.repeats || isCalledBy(later, left, read)) return 'anywhere';
  // Behind a `catch` the function goes on, though never in the block the error left.
  return held?.goesOn.length ? held.goesOn : reach;
}
/**
 * Finds the later step that goes on in a function which a step has ended. Another path, a new start, or a call of the function, also by itself in the returned expression, begins anew.
 * Called by {@link checkOnePath} for each step that ends one.
 * @returns The place of the later step, or -1.
 * @example stepBehindExit(steps, 1, left, read) // => 2
 */
function stepBehindExit(steps, index, left, read) {
  if (left.name !== undefined && read.sourceOf(left.path).flow().isOwnCallIn(steps[index], left.name)) return -1;
  let reach = left.exit.handlers;
  for (let at = index + 1; at < steps.length && steps[at].otherPath === undefined && steps[at].startedBy === undefined; at += 1) {
    reach = reachAfter(steps[at], reach, left, read);
    if (typeof reach === 'string') return reach === 'behind' ? at : -1;
  }
  return -1;
}
/**
 * Refuses a tour that goes on in a function after a step that ended it: a tour is one path that can really happen, and two returns of one function are two paths.
 * What the lines do is read with the tokens of the extension's source search (`sourceFlowOf`); no word of the author decides it.
 * Called by {@link checkCodeStepTour} once every citation holds.
 * @example checkOnePath(steps, read, report) // notes "steps[2].line: goes on in the function that steps[1] left at tide.ts:42. …"
 */
function checkOnePath(steps, read, report) {
  steps.forEach((step, index) => {
    const flow = read.sourceOf(step.path).flow(), exit = flow.exitIn(step), left = flow.functionAt(step.line);
    if (!exit || !left) return;
    const again = stepBehindExit(steps, index, { ...left, path: step.path, exit }, read);
    if (again === -1) return;
    const hint = exit.isConditional ? ` If line ${exit.line} does not return on this path, let “has” of steps[${index}] end before the return.` : '';
    report.add(`steps[${again}].line`, `goes on in the function that steps[${index}] left at ${step.path}:${exit.line}. A tour follows one path: leave this step out, cite before it the line that calls the function again, say in startedBy what starts it again, or begin another path here with otherPath.${hint}`);
  });
}
/** Checks that a tour is connected: every step starts at a part the path has reached, or says what starts it, and every part is reached. Called by {@link checkCodeStepTour}. @example checkConnected({ parts, steps }, ids, report) // notes "steps[1].from: “page” is not reached yet…" */
function checkConnected({ parts, steps }, ids, report) {
  const reached = new Set([steps[0].from]);
  steps.forEach((step, index) => {
    for (const end of ['from', 'to']) if (!ids.has(step[end])) report.add(`steps[${index}].${end}`, `“${step[end]}” is no id of parts.`);
    // A timer, a queue or another request starts a part that nobody of the path called.
    if (step.startedBy !== undefined) reached.add(step.from);
    if (ids.has(step.from) && !reached.has(step.from)) report.add(`steps[${index}].from`, `“${step.from}” is not reached yet; a step starts at a part an earlier step reached. When something outside of this path starts it, say what in startedBy, such as "the timer of the queue".`);
    reached.add(step.to);
  });
  parts.forEach(({ id }, index) => { if (!reached.has(id)) report.add(`parts[${index}].id`, `no step reaches “${id}”; take the part out or add its step.`); });
}
/** Checks what the fields of a Code Step Tour say together. Called once every field has its form. @example checkCodeStepTour(record, read, report) */
function checkCodeStepTour(record, read, report) {
  const ids = checkDistinctIds(record.parts, 'parts', report);
  record.parts.forEach((part, index) => checkCitation(part, `parts[${index}]`, read, report));
  record.steps.forEach((step, index) => {
    const place = `steps[${index}]`, source = checkCitation(step, place, read, report);
    if (source && step.endLine !== undefined) checkRange(step, place, { lineCount: source.shown.length, most: CODE_LIMITS.lit }, report);
  });
  checkConnected(record, ids, report);
  if (record.steps[0].otherPath !== undefined) report.add('steps[0].otherPath', 'the first step begins the tour’s own path; leave this field out.');
  // The path is read from the cited lines, so each has to be right first.
  if (!report.problems.length) checkOnePath(record.steps, read, report);
}

// ---- Drawing ----

/** Draws a Decision Table: every row with its result and the code that gives it, and a row of buttons that only the page script shows. Called for its records. @example drawDecisionTable(record, read) */
function drawDecisionTable({ conditions, rows }, read) {
  const words = { true: 'yes', false: 'no', any: 'either' };
  const head = element('tr', {}, conditions.map(condition => element('th', { scope: 'col' }, wrappable(condition.label), element('span', { class: 'xp-at' }, placeLink(read, condition)))), ['Result', 'Source'].map(name => element('th', { scope: 'col' }, name)));
  const tried = element('tr', { class: 'xp-try', 'data-control': true, hidden: true },
    conditions.map((condition, index) => element('td', {}, element('button', { type: 'button', 'data-condition': index }, element('span', { class: 'sr-only' }, `${condition.label}: `), element('span', {}, 'yes')))),
    element('td', { colspan: 2 }, 'Press yes or no: the row that fits lights up.'));
  const drawnLine = row => { const [line] = shownLinesOf(read.sourceOf(row.path).shown, row.line, row.line, [row]); return element('code', {}, line.text, cutNote(line)); };
  const drawnSource = row => isCited(row) ? [drawnLine(row), element('span', { class: 'xp-at' }, placeLink(read, row))] : undefined;
  const drawnRow = row => element('tr', { 'data-when': answersTextOf(row.when, conditions) },
    conditions.map(({ id }) => element('td', {}, words[row.when[id]])),
    element('td', {}, row.cannotHappen ? element('i', {}, 'This cannot happen.') : row.result, reasoningOf(row)),
    element('td', {}, drawnSource(row)));
  return [element('div', { class: 'xp-scroll' }, element('table', {}, element('thead', {}, head, tried), element('tbody', {}, rows.map(drawnRow))))];
}
/** The longest shown line that still stands beside its callouts in a column of the Wiki; longer code gets the whole width. */
const CODE_BESIDE_NOTES = 46;
/** The most lines Numbered Callouts show whole: about what a window shows at once, so a pressed remark and its line stand in one view. Of a longer piece only the lines near its remarks are shown ({@link nearRemarks}), up to `near` on each side; a gap of up to `gap` lines is shown too, because its mark would take as much room. */
const WHOLE_CODE = { lines: 40, near: 3, gap: 2 };
/**
 * Leaves out of a long piece of code what stands far from every remark, with a mark for each gap that says how many lines are missing. Its first and its last line stay, so the reader sees which function it is and where it ends.
 * Called by {@link drawNumberedCallouts}.
 * @param lines - The lines of the piece ({@link shownLinesOf}).
 * @returns The lines to draw; an entry with `leftOut` stands for so many lines ({@link codeOf}).
 * @example nearRemarks(linesOneToNinety, [{ line: 60 }]).length // => 11, for line 1, a gap, lines 57 to 63, a gap and line 90
 */
function nearRemarks(lines, callouts) {
  if (lines.length <= WHOLE_CODE.lines) return lines;
  const isShown = ({ number }, index) => index === 0 || index === lines.length - 1 || callouts.some(({ line }) => Math.abs(number - line) <= WHOLE_CODE.near);
  const runs = [];
  lines.forEach((line, index) => {
    const isKept = isShown(line, index);
    if (runs.at(-1)?.isKept === isKept) runs.at(-1).lines.push(line);
    else runs.push({ isKept, lines: [line] });
  });
  return runs.flatMap(run => run.isKept || run.lines.length <= WHOLE_CODE.gap ? run.lines : [{ leftOut: run.lines.length }]);
}
/** Draws Numbered Callouts: the code with a number at each line that matters, and the notes with the same numbers. Called for its records. @example drawNumberedCallouts(record, read) */
function drawNumberedCallouts({ code, callouts }, read) {
  const lines = nearRemarks(shownLinesOf(read.sourceOf(code.path).shown, code.line, code.endLine, callouts), callouts);
  // Numbered from top to bottom, whatever order the record has.
  const notes = callouts.toSorted((one, other) => one.line - other.line);
  const noteAt = number => notes.findIndex(({ line }) => line === number);
  const isLong = lines.some(({ text = '' }) => text.length > CODE_BESIDE_NOTES);
  return [element('div', { class: isLong ? 'xp-pair xp-long' : 'xp-pair' },
    element('div', {}, element('p', { class: 'xp-at' }, placeLink(read, code)),
      codeOf(lines, number => noteAt(number) === -1 ? { class: 'xp-line' } : { class: 'xp-line xp-noted', 'data-note': noteAt(number), mark: markOf(noteAt(number)) })),
    element('ol', { class: 'xp-notes' }, notes.map((note, index) => element('li', {},
      element('span', { class: 'xp-press', 'data-press': true, 'data-go': index }, markOf(index), ' ', element('span', {}, note.text)),
      element('span', { class: 'xp-at' }, placeLink(read, { path: code.path, line: note.line }, `line ${note.line}`)),
      reasoningOf(note)))))];
}
/** Groups a tour's steps by the file they run in, in order; a file the path comes back to stands again, and another path or a new start begins a group of its own. Called by {@link drawCodeStepTour}. @example fileGroupsOf([{ path: 'a' }, { path: 'a' }, { path: 'b' }]) // => [{ path: 'a', first: 0, steps: […], … }, { path: 'b', first: 2, steps: […], … }] */
function fileGroupsOf(steps) {
  const groups = [];
  steps.forEach((step, index) => {
    const { path, otherPath, startedBy } = step;
    if (groups.at(-1)?.path !== path || otherPath !== undefined || startedBy !== undefined) groups.push({ path, first: index, otherPath, startedBy, steps: [] });
    groups.at(-1).steps.push({ step, index });
  });
  return groups;
}
/** Draws the code of one step: the lines that run, lit, with a few lines around them, and what the step adds in words. Called by {@link drawCodeStepTour}. @example drawStepCode(step, 0, read) */
function drawStepCode(step, index, read) {
  return element('div', { class: 'xp-panel', 'data-panel': index, hidden: index > 0 || undefined },
    element('p', { class: 'xp-at' }, placeLink(read, step)),
    codeAround(read, step),
    step.text === undefined ? undefined : element('p', {}, step.text),
    reasoningOf(step));
}
/** Draws a Code Step Tour: the files with their steps on the left, an arrow between the acting parts for each step, and below the code of one step. Called for its records. @example drawCodeStepTour(record, read) */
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
        [['Another path', group.otherPath], ['Started by', group.startedBy]].map(([name, words]) => words === undefined ? undefined : element('p', { class: 'xp-other' }, element('b', {}, name), ` ${words}`)),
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
/** Whether a printed table is one the script may operate: no more conditions than {@link MOST_CONDITIONS} and exactly one row for every combination, as the publisher checked it before it printed it. Called by {@link operateDecisionTable}. @example isWholeTable(1, ['y', 'n']) // => true */
function isWholeTable(count, rows) {
  if (count < 1 || count > MOST_CONDITIONS || !rows.every(row => row.length === count && /^[yn-]+$/.test(row))) return false;
  return combinationsOf(count).every(combination => rows.filter(row => fitsAnswers(row, combination)).length === 1);
}
/** Lights the row of a Decision Table that fits the chosen conditions. Called by {@link startExplainers}. @returns Whether the printed table is one the script may operate. @example operateDecisionTable(figure) // => true */
function operateDecisionTable(figure) {
  const buttons = [...figure.querySelectorAll('button[data-condition]')], rows = [...figure.querySelectorAll('tr[data-when]')];
  const answers = rows.map(row => row.dataset.when);
  const isPrintedWhole = buttons.every(button => button.children.length === 2) && rows.every(row => row.cells.length === buttons.length + 2);
  if (!isPrintedWhole || !holdsParts(figure, ['[data-said]']) || !isWholeTable(buttons.length, answers)) return false;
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
  if (!holdsParts(figure, ['[data-said]']) || !isCounted(texts, 'go') || !isCounted(lines, 'note') || texts.length !== lines.length) return false;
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
/** Whether what is printed of a Code Step Tour is whole: every step with its two texts and its panel, and no press that leads nowhere. Called by {@link operateTour}. @example isWholeTour(figure, { steps, panels, texts }) // => true */
function isWholeTour(figure, { steps, panels, texts }) {
  const isPrinted = step => step.children.length === 1 && holdsParts(step, ['.xp-words > span', '.sr-only']);
  if (!steps.every(isPrinted) || !texts.every(text => Number(text.dataset.go) in steps)) return false;
  return holdsParts(figure, ['[data-said]', '[data-count]']) && isCounted(steps, 'step') && isCounted(panels, 'panel') && steps.length === panels.length;
}
/** Walks a Code Step Tour: Back and Next move one step, a file or a step is chosen by pressing it. Called by {@link startExplainers}. @returns Whether the printed figure is one the script may operate. @example operateTour(figure) // => true */
function operateTour(figure) {
  const steps = [...figure.querySelectorAll('[data-step]')], panels = [...figure.querySelectorAll('[data-panel]')];
  const texts = [...figure.querySelectorAll('[data-press]')], moves = [...figure.querySelectorAll('button[data-move]')];
  if (!isWholeTour(figure, { steps, panels, texts })) return false;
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
    figure.querySelector('[data-said]').textContent = `Step ${current + 1} of ${steps.length}: ${words.firstChild.textContent},${between.textContent}`;
  };
  for (const button of texts.map(toButton)) button.addEventListener('click', () => go(Number(button.dataset.go)));
  for (const button of moves) button.addEventListener('click', () => go(current + Number(button.dataset.move)));
  show();
  return true;
}
/**
 * Makes the figures of a page operable. A figure is taken over only when what is printed has the form its kind needs, read again here; any other figure stays as printed and readable, and one that fails to start stops no other.
 * Runs once at the end of a page that has figures, as the last line of this family’s script.
 * @param root - The document.
 * @example startExplainers(document)
 */
function startExplainers(root) {
  const operate = new Map([['decision-table', operateDecisionTable], ['numbered-callouts', operateCallouts], ['code-step-tour', operateTour]]);
  for (const figure of root.querySelectorAll('figure[data-explainer]')) {
    const start = operate.get(figure.dataset.explainer);
    try { if (!start || !start(figure)) continue; } catch { continue; }
    figure.dataset.live = '';
    for (const control of figure.querySelectorAll('[data-control]')) control.hidden = false;
  }
}
/** Every function of the page script, each written so that it needs only the others of this list and the page. */
const PAGE_FUNCTIONS = [combinationsOf, fitsAnswers, isWholeTable, isCounted, holdsParts, toButton, operateDecisionTable, operateCallouts, isWholeTour, operateTour, startExplainers];
/** The style every figure shares, with that of the three kinds of this family, in the colours, sizes and spacing of the Wiki's shell: one accent, for what is chosen now, and no motion. A figure holds its own hidden sentences (`position`), which else would make the whole window longer than the page. Printed only into a page with figures. No rule needs a style attribute, which the Study's policy refuses. */
const LINE_STYLES = `
.codebook-explainer{--lit:color-mix(in srgb,var(--link) 14%,transparent);container-type:inline-size;position:relative;margin:1.5rem 0;padding:.8rem 0 .9rem;border-block:1px solid var(--border);font-size:.875rem}
.wiki-article .codebook-explainer p{margin:.35rem 0}.codebook-explainer figcaption{font-size:1rem;margin-bottom:.6rem}.codebook-explainer figcaption p{margin:.1rem 0 0}
.xp-at{font-size:.75rem;font-weight:400;overflow-wrap:break-word}.xp-why{display:block;margin-top:.15rem}.xp-why>b{font-size:.75rem;color:var(--muted)}.xp-still{font-size:.75rem;color:var(--muted)}[data-live] .xp-still{display:none}
.xp-mark{flex:none;display:inline-block;min-width:1.2rem;border-radius:.6rem;background:var(--panel-2);color:var(--text);font:600 .7rem/1.2rem system-ui,sans-serif;text-align:center}
.xp-scroll{position:relative;overflow-x:auto}.wiki-article .codebook-explainer table{font-size:.875rem}.wiki-article .codebook-explainer :is(th,td){padding:.4rem .6rem;vertical-align:top}.codebook-explainer th .xp-at,.codebook-explainer td .xp-at{display:block}.codebook-explainer td code{white-space:pre-wrap;overflow-wrap:anywhere}.codebook-explainer td:last-child{min-width:11rem}
.xp-try td{color:var(--muted);font-size:.8rem}.xp-try button{min-width:3.2rem;color:var(--text)}
.codebook-explainer .xp-lit{background:var(--lit)}.codebook-explainer tr.xp-lit td:first-child,.codebook-explainer .xp-line.xp-lit{box-shadow:inset 3px 0 var(--link)}
.codebook-explainer .xp-code{margin:.3rem 0 0;padding:.4rem 0}.xp-code code{display:block}.xp-line{display:block;position:relative;padding:0 .7rem 0 3.3rem;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}.xp-line::before{content:attr(data-line);position:absolute;left:0;width:2.5rem;text-align:right;color:var(--muted)}.codebook-explainer .xp-line.xp-lit::before{color:var(--text)}.xp-panel .xp-line:not(.xp-lit){color:var(--muted)}
.xp-pair .xp-line{padding-left:4.6rem}.xp-pair .xp-line::before{left:1.3rem}.xp-pair .xp-mark{border:1px solid var(--border);line-height:1.1rem;background:var(--panel)}.xp-line .xp-mark{position:absolute;left:.5rem;top:.05rem;min-width:1rem;font-size:.625rem;line-height:.95rem}.xp-cut{display:block;padding:.15rem .7rem .15rem 3.3rem;color:var(--muted);font-style:italic}.xp-pair .xp-cut{padding-left:4.6rem}
.xp-line.xp-lit .xp-mark,[aria-pressed=true] .xp-mark,.xp-step.xp-lit .xp-mark{background:var(--link);border-color:var(--link);color:var(--bg)}
.wiki-article .codebook-explainer ol{list-style:none;margin:0;padding:0}.wiki-article .codebook-explainer .xp-notes{margin-top:.5rem}.xp-notes li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:0 .8rem;align-items:baseline;padding:.1rem 0}.xp-notes .xp-why{margin:0 0 0 1.8rem}
.xp-press{display:flex;gap:.6rem;align-items:baseline}button.xp-press{width:100%;padding:.15rem 0;border:0;border-radius:4px;background:none;text-align:left}button.xp-press:hover{background:var(--panel-2)}
${Array.from({ length: MOST_LANES }, (_nothing, index) => `.xp-parts-${index + 1}{--parts:${index + 1}}.xp-from-${index}{--from:${index}}.xp-to-${index}{--to:${index}}`).join('')}
.codebook-explainer .xp-row{display:grid;grid-template-columns:minmax(0,17rem) minmax(0,1fr);gap:0;align-items:stretch;padding:0}.xp-names{display:grid;grid-template-columns:repeat(var(--parts),minmax(0,1fr));align-items:end;text-align:center;font-size:.8rem;line-height:1.25}.xp-names a{padding:0 .2rem .3rem;overflow-wrap:anywhere}
.wiki-article .codebook-explainer .xp-other{margin:.6rem 0 0;padding-top:.3rem;border-top:1px solid var(--border)}.codebook-explainer .xp-file{font-size:.75rem;color:var(--muted)}.xp-file>:first-child{padding:.3rem 0 .05rem;overflow-wrap:anywhere}.xp-words{display:flex;gap:.6rem;align-items:baseline;padding:.1rem .5rem}.xp-line-number,.xp-words i{font-size:.75rem;color:var(--muted)}
.xp-lanes{position:relative;background:repeating-linear-gradient(to right,transparent 0 calc(50%/var(--parts) - .5px),var(--border) 0 calc(50%/var(--parts) + .5px),transparent 0 calc(100%/var(--parts)))}.xp-arrow{--ink:var(--muted);position:absolute;top:calc(50% - 1px);left:calc((min(var(--from),var(--to)) + .5)*100%/var(--parts));width:calc((max(var(--from),var(--to)) - min(var(--from),var(--to)))*100%/var(--parts));border-top:2px solid var(--ink)}.xp-arrow::after{content:"";position:absolute;right:0;top:-6px;border:5px solid transparent;border-left:8px solid var(--ink);border-right:0}.xp-back .xp-arrow::after{right:auto;left:0;border-right:8px solid var(--ink);border-left:0}
.xp-inside .xp-arrow{width:10px;height:10px;margin:-4px 0 0 -5px;border:2px solid var(--ink);border-radius:50%;background:var(--bg)}.xp-inside .xp-arrow::after{content:none}
.xp-step.xp-lit .xp-arrow{--ink:var(--link)}.xp-ahead .xp-arrow{--ink:var(--border)}.xp-ahead .xp-words{color:var(--muted)}
.xp-bar{display:flex;gap:.5rem;align-items:center}.xp-bar [aria-disabled=true]{color:var(--muted);cursor:default}.xp-panels{display:grid}[data-live] .xp-panel{grid-area:1/1;min-width:0}[data-live] .xp-panel[hidden]{display:block!important;visibility:hidden}
@container (max-width:36rem){.codebook-explainer .xp-row{grid-template-columns:minmax(0,11rem) minmax(0,1fr)}.xp-names{font-size:.7rem}.xp-names a{padding-inline:0}}@container (min-width:40rem){.xp-pair:not(.xp-long){display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:1.2rem}}@container (min-width:60rem){.xp-pair.xp-long{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:1.2rem}}
`.trim();

// ---- The family ----

/** Ends the drawing of a kind with the sentence for a page without its script and the place where the script speaks. Used in {@link LINES}. @example withEnd(drawDecisionTable)(record, read) */
const withEnd = draw => (record, read) => [...draw(record, read), ...drawnEnd()];
/** The kinds of this family by their name on the Explainer Pattern page. */
const LINE_KINDS = new Map([
  ['decision-table', {
    fields: {
      conditions: listOf(1, MOST_CONDITIONS, { id: identifier, label: textOf(TEXT_LIMITS.name), ...CITED_FIELDS }),
      rows: listOf(2, 2 ** MOST_CONDITIONS, { when: answers, result: optional(textOf(TEXT_LIMITS.text)), cannotHappen: newerField(4, marked), ...PLACE_FIELDS, ...INFERRED_FIELD }),
    },
    check: checkDecisionTable, draw: withEnd(drawDecisionTable),
  }],
  ['code-step-tour', {
    fields: {
      parts: listOf(1, MOST_LANES, { id: identifier, label: textOf(TEXT_LIMITS.part), ...CITED_FIELDS }),
      steps: listOf(2, ANY_NUMBER, { from: identifier, to: identifier, label: textOf(TEXT_LIMITS.step), ...CITED_FIELDS, endLine: optional(lineNumber), text: optional(textOf(TEXT_LIMITS.text)), startedBy: newerField(4, textOf(TEXT_LIMITS.text)), otherPath: optional(textOf(TEXT_LIMITS.text)), ...INFERRED_FIELD }),
    },
    check: checkCodeStepTour, draw: withEnd(drawCodeStepTour),
  }],
  ['numbered-callouts', {
    fields: {
      code: objectOf({ path: textOf(TEXT_LIMITS.path), line: lineNumber, endLine: lineNumber }),
      callouts: listOf(1, ANY_NUMBER, { line: lineNumber, has: textOf(TEXT_LIMITS.piece), text: textOf(TEXT_LIMITS.text), ...INFERRED_FIELD }),
    },
    check: checkNumberedCallouts, draw: withEnd(drawNumberedCallouts),
  }],
]);
/** The family as `explainer-families.mjs` lists it. */
export const LINES = {
  module: 'explainer-lines.mjs', reference: 'explainer-patterns.md', since: 1, isInEveryPage: true,
  kinds: LINE_KINDS, styles: LINE_STYLES, script: () => pageScriptOf([`const MOST_CONDITIONS = ${MOST_CONDITIONS};`], PAGE_FUNCTIONS, 'startExplainers(document);'),
};
